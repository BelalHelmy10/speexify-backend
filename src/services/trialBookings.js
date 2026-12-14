import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../lib/prisma.js";
import { findSessionConflictsWithClient, lockSchedulingResources } from "./sessionsService.js";
import { logger } from "../lib/logger.js";

export const ACTIVE_STATUSES = ["RESERVED", "CONFIRMED"];
export const DEFAULT_SETTINGS = { leadHours: 12, horizonDays: 14, durationMin: 30, bufferMin: 0 };
export const tokenHash = (token) => createHash("sha256").update(token).digest("hex");
// Marks a learner change that left the booking as it was (repeat cancel, same time),
// so the route does not alert the team twice. Symbols never reach the JSON response.
export const UNCHANGED = Symbol("unchanged");
const unchanged = (booking) => Object.assign(booking, { [UNCHANGED]: true });
// What a change did to the trial's classroom session ({ booked, moved,
// reassigned, cancelled, waiting }), so the route can tell the learner and the
// trainer once the change is saved.
export const EFFECTS = Symbol("effects");
const withEffects = (booking, effects) => Object.assign(booking, { [EFFECTS]: effects });
const HOUR = 3600000;
export const TRIAL_SESSION_TITLE = "Trial Session";
const withSession = { slot: true, session: { select: { id: true, startAt: true, endAt: true, status: true } } };
export function fail(code, status = 409) { throw Object.assign(new Error(code), { status, code }); }
export const settings = async (db = prisma) => (await db.trialBookingSettings.findUnique({ where: { id: 1 } })) || DEFAULT_SETTINGS;

// Every trial mutation takes the same transaction-scoped PostgreSQL lock. This
// serializes capacity, cancellation, rescheduling and trainer assignment across
// API processes. The database CHECK and UNIQUE constraints remain a backstop.
export async function mutateTrial(work, db = prisma) {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(73639122)`;
    return work(tx);
  }, { maxWait: 10000, timeout: 15000 });
}

// When the trial takes place: its classroom session's time once it has one
// (an admin may have moved the session), otherwise the booked time.
export function trialTime(row) {
  const session = row.session && row.session.status !== "canceled" ? row.session : null;
  if (!session) return { startAt: row.slot.startAt, endAt: row.slot.endAt };
  const length = +row.slot.endAt - +row.slot.startAt;
  return { startAt: session.startAt, endAt: session.endAt || new Date(+session.startAt + length) };
}
export function publicBooking(row) {
  const { startAt, endAt } = trialTime(row);
  return { id: row.id, name: row.name, phone: row.phone, locale: row.locale, timezone: row.timezone, status: row.status,
    slot: { id: row.slot.id, startAt, endAt } };
}
export async function findManaged(tx, token) {
  const row = await tx.trialBooking.findUnique({ where: { tokenHash: tokenHash(token) }, include: withSession });
  if (!row || new Date(trialTime(row).endAt).getTime() + 30 * 86400000 < Date.now()) fail("BOOKING_NOT_FOUND", 404);
  return row;
}
// ── Trainers' other sessions ────────────────────────────────────────────────
// A trainer's trial time closes by itself while they have a classroom session
// (a course lesson, another trial, a training) overlapping it, buffer included,
// and opens again if that session is cancelled or moved. Nothing is switched off.
export async function trainerSessions(db, slots, { excludeSessionId = null } = {}) {
  const trainerIds = [...new Set(slots.map((s) => s.trainerId).filter(Boolean))];
  if (!trainerIds.length) return [];
  const from = Math.min(...slots.map((s) => +s.startAt));
  const to = Math.max(...slots.map((s) => +s.endAt + s.bufferMin * 60000));
  return db.session.findMany({
    where: {
      status: { not: "canceled" },
      ...(excludeSessionId ? { id: { not: excludeSessionId } } : {}),
      startAt: { gte: new Date(from - 12 * HOUR), lt: new Date(to) },
      OR: [{ teacherId: { in: trainerIds } }, { participants: { some: { userId: { in: trainerIds }, status: { not: "canceled" } } } }],
    },
    select: { startAt: true, endAt: true, teacherId: true, participants: { where: { status: { not: "canceled" } }, select: { userId: true } } },
  });
}
// A session with no end time counts as an hour long.
export function trainerBusy(slot, sessions) {
  if (!slot.trainerId) return false;
  const gap = slot.bufferMin * 60000;
  return sessions.some((s) => (s.teacherId === slot.trainerId || (s.participants || []).some((p) => p.userId === slot.trainerId))
    && +s.startAt < +slot.endAt + gap && (s.endAt ? +s.endAt : +s.startAt + HOUR) + gap > +slot.startAt);
}
export async function withoutBusyTrainers(db, slots, options) {
  const sessions = await trainerSessions(db, slots, options);
  return sessions.length ? slots.filter((s) => !trainerBusy(s, sessions)) : slots;
}

// The learner picks a time, not a trainer. If the row they were shown has just
// filled (or its trainer is now busy), any other open row at the same time is used.
export async function availableSlot(tx, id, { excludeSessionId = null } = {}) {
  const requested = await tx.trialSlot.findUnique({ where: { id } });
  if (!requested) fail("SLOT_UNAVAILABLE");
  const config = await settings(tx);
  const now = Date.now(); const at = requested.startAt.getTime();
  if (at < now + config.leadHours * 3600000 || at > now + config.horizonDays * 86400000) fail("SLOT_UNAVAILABLE");
  const open = (s) => s.enabled && s.reservedCount < s.capacity && +s.endAt === +requested.endAt;
  const siblings = await tx.trialSlot.findMany({ where: { startAt: requested.startAt, enabled: true, id: { not: requested.id } }, orderBy: [{ reservedCount: "asc" }, { id: "asc" }] });
  const [pick] = await withoutBusyTrainers(tx, [requested, ...siblings].filter(open), { excludeSessionId });
  if (!pick) fail("SLOT_UNAVAILABLE");
  return pick;
}

// Puts a trial on the learner's and trainer's timetables as a classroom
// session (a trial: no credit is used). Returns { session }, or { reason }
// when it can't, and then the booking waits for the team.
async function scheduleSession(tx, { learnerId, trainerId, startAt, endAt }) {
  if (!trainerId) return { reason: "NO_TRAINER" };
  if (!learnerId) return { reason: "NO_ACCOUNT" };
  await lockSchedulingResources(tx, { learnerIds: [learnerId], teacherId: trainerId });
  const clash = await findSessionConflictsWithClient(tx, { startAt, endAt, userId: learnerId, teacherId: trainerId });
  // The team already made this trial's session by hand (the old way): use it.
  const madeByHand = clash.length === 1 && clash[0].userId === learnerId && clash[0].teacherId === trainerId && +clash[0].startAt === +startAt ? clash[0] : null;
  if (madeByHand && !(await tx.trialBooking.findFirst({ where: { sessionId: madeByHand.id } }))) return { session: madeByHand, existing: true };
  if (clash.length) return { reason: "SCHEDULE_CLASH" };
  const session = await tx.session.create({ data: { type: "ONE_ON_ONE", isTrial: true, title: TRIAL_SESSION_TITLE, userId: learnerId, teacherId: trainerId, startAt, endAt } });
  await tx.sessionParticipant.create({ data: { sessionId: session.id, userId: learnerId } });
  return { session };
}
// Makes the session for a booking and confirms the booking.
async function attachSession(tx, row) {
  const result = await scheduleSession(tx, { learnerId: row.learnerId, trainerId: row.trainerId, startAt: row.slot.startAt, endAt: row.slot.endAt });
  if (!result.session) return { row, effects: { waiting: result.reason } };
  const updated = await tx.trialBooking.update({ where: { id: row.id }, data: { status: "CONFIRMED", sessionId: result.session.id }, include: withSession });
  // A session made by hand was announced when it was made.
  if (result.existing) return { row: updated, effects: { linked: result.session.id } };
  return { row: updated, effects: { booked: { session: result.session, learnerId: row.learnerId, trainerId: row.trainerId } } };
}
// One entry per start time with room, so the page never shows 5:00 pm twice.
export function publicTimes(slots) {
  const byStart = new Map();
  for (const s of slots) {
    if (!s.enabled || s.reservedCount >= s.capacity) continue;
    const key = +s.startAt; const seen = byStart.get(key);
    if (!seen || s.reservedCount < seen.reservedCount) byStart.set(key, s);
  }
  return [...byStart.values()].sort((a, b) => a.startAt - b.startAt).map((s) => ({ id: s.id, startAt: s.startAt, endAt: s.endAt }));
}
export async function reserveTrial(input, db = prisma) {
  return mutateTrial((tx) => reserveInTransaction(tx, input), db);
}
async function reserveInTransaction(tx, input) {
  const hash = tokenHash(input.token);
  const previous = await tx.trialBooking.findUnique({ where: { tokenHash: hash }, include: withSession });
  if (previous) return { booking: publicBooking(previous), created: false };
  // Old appointments must not block a later booking indefinitely if staff
  // have not yet marked attendance. Their history and status are preserved.
  await tx.trialBooking.updateMany({ where: { activePhone: input.phone, slot: { endAt: { lt: new Date() } } }, data: { activePhone: null } });
  if (await tx.trialBooking.findUnique({ where: { activePhone: input.phone } })) fail("ACTIVE_BOOKING_EXISTS");
  // A learner account holds one upcoming free session too, whatever number they type.
  if (input.learnerId && await tx.trialBooking.findFirst({ where: { learnerId: input.learnerId, status: { in: ACTIVE_STATUSES }, slot: { startAt: { gt: new Date() } } } })) fail("ACTIVE_BOOKING_EXISTS");
  const slot = await availableSlot(tx, input.slotId);
  await tx.trialSlot.update({ where: { id: slot.id }, data: { reservedCount: { increment: 1 } } });
  const row = await tx.trialBooking.create({ data: {
    tokenHash: hash, slotId: slot.id, name: input.name, phone: input.phone,
    activePhone: input.phone, locale: input.locale, timezone: input.timezone, trainerId: slot.trainerId,
    // Booked while signed in: the booking belongs to that learner account.
    learnerId: input.learnerId || null,
  }, include: withSession });
  // Booked with an account on a trainer's time: it goes straight onto both
  // timetables. Otherwise it waits for the team as Reserved.
  const { row: booked, effects } = await attachSession(tx, row);
  return { booking: publicBooking(booked), created: true, effects };
}

// ── Personal links ──────────────────────────────────────────────────────────
export const INVITE_DEFAULT_DAYS = 14;
export const newInviteToken = () => randomBytes(32).toString("hex");
const inviteState = (invite, now = new Date()) =>
  invite.bookingId ? "BOOKED" : invite.revokedAt ? "OFF" : invite.expiresAt <= now ? "EXPIRED" : "WAITING";

// Only what the person needs to recognise the link is theirs. A forwarded link
// never shows the full number.
export function publicInvite(invite, booking = null) {
  return { name: invite.name, phoneEnding: invite.phone.slice(-3), locale: invite.locale, booking: booking ? publicBooking(booking) : null };
}
async function openInvite(tx, token) {
  const invite = await tx.trialInvite.findUnique({ where: { token } });
  if (!invite) fail("INVITE_NOT_FOUND", 404);
  // Once booked, the link keeps working as the private booking link.
  if (invite.bookingId) return { invite, booking: await findManaged(tx, token) };
  if (inviteState(invite) !== "WAITING") fail("INVITE_EXPIRED", 410);
  return { invite, booking: null };
}
export async function lookupInvite(token, db = prisma) {
  const { invite, booking } = await openInvite(db, token);
  return publicInvite(invite, booking);
}
export async function reserveInvite({ token, slotId, timezone, learnerId = null }, db = prisma) {
  return mutateTrial(async (tx) => {
    const { invite, booking } = await openInvite(tx, token);
    if (booking) return { booking: publicBooking(booking), created: false };
    const result = await reserveInTransaction(tx, { token, slotId, timezone, learnerId, name: invite.name, phone: invite.phone, locale: invite.locale });
    await tx.trialInvite.update({ where: { id: invite.id }, data: { bookingId: result.booking.id } });
    return result;
  }, db);
}
export function adminInvite(invite, now = new Date()) {
  const booking = invite.booking ? { id: invite.booking.id, status: invite.booking.status, slot: { startAt: invite.booking.slot.startAt, endAt: invite.booking.slot.endAt } } : null;
  return { id: invite.id, token: invite.token, name: invite.name, phone: invite.phone, locale: invite.locale, createdAt: invite.createdAt, expiresAt: invite.expiresAt, revokedAt: invite.revokedAt, state: inviteState(invite, now), booking };
}
export async function createInvite({ name, phone, locale, days = INVITE_DEFAULT_DAYS }, db = prisma) {
  const invite = await db.trialInvite.create({ data: { token: newInviteToken(), name, phone, locale, expiresAt: new Date(Date.now() + days * 86400000) }, include: { booking: { include: { slot: true } } } });
  return adminInvite(invite);
}
// Switching a link off only stops new bookings; a booked link stays the
// person's way to manage that booking, so it cannot be switched off.
export async function setInviteActive(id, active, db = prisma) {
  return mutateTrial(async (tx) => {
    const invite = await tx.trialInvite.findUnique({ where: { id } });
    if (!invite) fail("INVITE_NOT_FOUND", 404);
    if (invite.bookingId) fail("INVITE_USED");
    const renewed = new Date(Date.now() + INVITE_DEFAULT_DAYS * 86400000);
    const data = active ? { revokedAt: null, expiresAt: invite.expiresAt > renewed ? invite.expiresAt : renewed } : { revokedAt: new Date() };
    return adminInvite(await tx.trialInvite.update({ where: { id }, data, include: { booking: { include: { slot: true } } } }));
  }, db);
}
export async function changeTrial(input, db = prisma) {
  return mutateTrial(async (tx) => changeRow(tx, await findManaged(tx, input.token), input), db);
}
// The same change, made by the signed-in learner the booking belongs to.
export async function changeOwnTrial({ learnerId, bookingId, ...input }, db = prisma) {
  return mutateTrial(async (tx) => {
    const row = await tx.trialBooking.findFirst({ where: { id: bookingId, learnerId }, include: withSession });
    if (!row) fail("BOOKING_NOT_FOUND", 404);
    return changeRow(tx, row, input);
  }, db);
}
// The learner's free session for their dashboard: the upcoming one, or else
// the most recent one that ended less than 30 days ago.
export async function learnerTrial(learnerId, db = prisma) {
  const include = { ...withSession, trainer: { select: { name: true } } };
  const upcoming = await db.trialBooking.findFirst({ where: { learnerId, status: { in: ACTIVE_STATUSES }, slot: { endAt: { gt: new Date() } } }, orderBy: { slot: { startAt: "asc" } }, include });
  const row = upcoming || await db.trialBooking.findFirst({ where: { learnerId, slot: { endAt: { gt: new Date(Date.now() - 30 * 86400000) } } }, orderBy: [{ slot: { startAt: "desc" } }, { updatedAt: "desc" }], include });
  return row ? { ...publicBooking(row), trainerName: row.trainer?.name || null } : null;
}
async function changeRow(tx, row, input) {
  if (input.action === "cancel" && row.status === "CANCELLED") return unchanged(publicBooking(row));
  const time = trialTime(row);
  if (!ACTIVE_STATUSES.includes(row.status) || time.startAt <= new Date()) fail("BOOKING_CLOSED");
  if (input.action === "reschedule") {
    const requested = await tx.trialSlot.findUnique({ where: { id: input.slotId } });
    if (input.slotId === row.slotId || (requested && +requested.startAt === +time.startAt)) return unchanged(publicBooking(row));
  }
  const live = row.session?.status === "scheduled" ? row.session : null;
  const next = input.action === "reschedule" ? await availableSlot(tx, input.slotId, { excludeSessionId: live?.id }) : null;
  if (next) await tx.trialSlot.update({ where: { id: next.id }, data: { reservedCount: { increment: 1 } } });
  await tx.trialSlot.update({ where: { id: row.slotId }, data: { reservedCount: { decrement: 1 } } });
  const cancelSession = async () => ({ session: await tx.session.update({ where: { id: live.id }, data: { status: "canceled" } }), learnerId: row.learnerId, trainerId: row.trainerId });
  if (!next) {
    const cancelled = live ? await cancelSession() : null;
    const booking = await tx.trialBooking.update({ where: { id: row.id }, data: { status: "CANCELLED", activePhone: null, trainerId: null }, include: withSession });
    return withEffects(publicBooking(booking), cancelled ? { cancelled } : null);
  }
  // The session moves with the booking, to the new time's trainer.
  if (live && next.trainerId) {
    await lockSchedulingResources(tx, { learnerIds: [row.learnerId, row.trainerId].filter(Boolean), teacherId: next.trainerId });
    const clash = await findSessionConflictsWithClient(tx, { startAt: next.startAt, endAt: next.endAt, userId: row.learnerId, teacherId: next.trainerId, excludeId: live.id });
    if (clash.length) fail("SLOT_UNAVAILABLE");
    const session = await tx.session.update({ where: { id: live.id }, data: { startAt: next.startAt, endAt: next.endAt, teacherId: next.trainerId } });
    const booking = await tx.trialBooking.update({ where: { id: row.id }, data: { slotId: next.id, trainerId: next.trainerId, status: "CONFIRMED" }, include: withSession });
    return withEffects(publicBooking(booking), { moved: { session, learnerId: row.learnerId, previousStartAt: live.startAt, previousTrainerId: row.trainerId } });
  }
  // A time with no trainer: the old session is cancelled and the team assigns one.
  const cancelled = live ? await cancelSession() : null;
  const moved = await tx.trialBooking.update({ where: { id: row.id }, data: { slotId: next.id, trainerId: next.trainerId, status: "RESERVED", sessionId: null }, include: withSession });
  const { row: booking, effects } = await attachSession(tx, moved);
  return withEffects(publicBooking(booking), { ...effects, ...(cancelled ? { cancelled } : {}) });
}

export function localToInstant(date, time, timezone = "Africa/Cairo") {
  const target = `${date}T${time}:00`;
  const wall = Date.parse(`${target}Z`);
  if (!Number.isFinite(wall)) fail("INVALID_DATE", 400);
  const format = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const candidates = new Set();
  // Sampling both sides of a transition detects nonexistent/ambiguous local
  // times; neither is silently moved to a different appointment time.
  for (const delta of [-36, 0, 36]) {
    const sample = wall + delta * 3600000;
    const displayed = format.format(new Date(sample)).replace(" ", "T");
    const offset = Date.parse(`${displayed}Z`) - sample;
    const instant = wall - offset;
    if (format.format(new Date(instant)).replace(" ", "T") === target) candidates.add(instant);
  }
  if (candidates.size !== 1) fail("AMBIGUOUS_OR_INVALID_TIME", 400);
  return new Date([...candidates][0]);
}
export function generateSlots(input) {
  const start = localToInstant(input.date, input.startTime);
  const end = localToInstant(input.date, input.endTime);
  if (start <= new Date() || end <= start) fail("INVALID_DATE", 400);
  const slots = [];
  for (let at = start.getTime(); at + input.durationMin * 60000 <= end.getTime(); at += (input.durationMin + input.bufferMin) * 60000) {
    slots.push({ startAt: new Date(at), endAt: new Date(at + input.durationMin * 60000), bufferMin: input.bufferMin, capacity: input.capacity });
  }
  if (!slots.length || slots.length > 96) fail("INVALID_DATE", 400);
  return slots;
}

// Compares numbers however they were typed: 01001234567, +20 100 123 4567, 0020…
export function samePhone(a, b) {
  const tail = (value) => String(value || "").replace(/\D/g, "").slice(-10);
  return tail(a).length === 10 && tail(a) === tail(b);
}
// Accounts an admin could link to this booking. A matching phone number only
// puts an account first in the list: nobody has verified either number, so
// the admin confirms who it is.
export async function learnerMatches(id, q = "", db = prisma) {
  const booking = await db.trialBooking.findUnique({ where: { id }, select: { phone: true } });
  if (!booking) fail("BOOKING_NOT_FOUND", 404);
  const select = { id: true, name: true, email: true, phone: true };
  const active = { role: "learner", isDisabled: false, deletedAt: null };
  const ending = String(booking.phone).replace(/\D/g, "").slice(-10);
  const search = q.trim();
  const [byPhone, bySearch] = await Promise.all([
    ending.length === 10 ? db.user.findMany({ where: { ...active, phone: { endsWith: ending } }, select, take: 10 }) : [],
    search.length >= 2
      ? db.user.findMany({
        where: { ...active, OR: ["name", "email", "phone"].map((field) => ({ [field]: { contains: search, mode: "insensitive" } })) },
        select, orderBy: { name: "asc" }, take: 10,
      })
      : [],
  ]);
  return [...new Map([...byPhone, ...bySearch].map((u) => [u.id, u])).values()]
    .map(({ phone, ...u }) => ({ ...u, samePhone: samePhone(phone, booking.phone) }))
    .sort((a, b) => Number(b.samePhone) - Number(a.samePhone));
}

export async function updateAdminBooking(id, data, db = prisma, { actorId = null } = {}) {
  return mutateTrial(async (tx) => {
    const row = await tx.trialBooking.findUnique({ where: { id }, include: withSession });
    if (!row) fail("BOOKING_NOT_FOUND", 404);
    const status = data.status || row.status;
    const trainerId = data.trainerId === undefined ? row.trainerId : data.trainerId;
    const learnerId = data.learnerId === undefined ? row.learnerId : data.learnerId;
    const time = trialTime(row);
    const live = row.session?.status === "scheduled" ? row.session : null;
    if (!ACTIVE_STATUSES.includes(row.status) && status !== row.status) fail("BOOKING_CLOSED");
    if (["COMPLETED", "NO_SHOW"].includes(status) && time.endAt > new Date()) fail("SESSION_NOT_FINISHED");
    if (status === "CONFIRMED" && !trainerId) fail("TRAINER_REQUIRED", 400);
    // Once its classroom session exists, the session is the trial: it can get
    // another trainer or be cancelled from here, but not go back to waiting or
    // change learner (do that on the session itself).
    if (live && status === "RESERVED") fail("ALREADY_SCHEDULED");
    if (live && (learnerId ?? null) !== (row.learnerId ?? null)) fail("SESSION_LEARNER_LOCKED");
    // Confirming an upcoming trial makes its session, which needs the learner's account.
    const makeSession = status === "CONFIRMED" && row.status !== "CONFIRMED" && !live && time.startAt > new Date();
    if (makeSession && !learnerId) fail("LEARNER_REQUIRED", 400);
    if (trainerId && ACTIVE_STATUSES.includes(status) && (trainerId !== row.trainerId || (status === "CONFIRMED" && row.status !== "CONFIRMED"))) {
      const trainer = await tx.user.findUnique({ where: { id: trainerId } });
      if (!trainer || trainer.role !== "teacher" || trainer.isDisabled) fail("INVALID_TRAINER", 400);
      const startAt = new Date(time.startAt), endAt = new Date(time.endAt);
      const end = new Date(endAt.getTime() + row.slot.bufferMin * 60000);
      const other = await tx.trialBooking.findMany({ where: { id: { not: id }, trainerId, status: { in: ACTIVE_STATUSES }, slot: { startAt: { lt: end }, endAt: { gt: new Date(startAt.getTime() - 60 * 60000) } } }, include: { slot: true } });
      const conflict = other.some((b) => b.slot.endAt.getTime() + b.slot.bufferMin * 60000 > startAt.getTime());
      const sessions = await tx.session.findMany({ where: { teacherId: trainerId, status: { not: "canceled" }, ...(live ? { id: { not: live.id } } : {}), startAt: { lt: end }, OR: [{ endAt: { gt: new Date(startAt.getTime() - row.slot.bufferMin * 60000) } }, { endAt: null }] }, select: { startAt: true, endAt: true, user: { select: { phone: true } }, participants: { select: { user: { select: { phone: true } } } } } });
      // A classroom session made by hand for this same learner (before trials
      // made their own) is the trial itself, not a clash.
      const sameLearner = (session) => [session.user?.phone, ...session.participants.map((p) => p.user?.phone)].some((phone) => samePhone(phone, row.phone));
      const sessionConflict = sessions.some((s) => !sameLearner(s) && (s.endAt?.getTime() ?? s.startAt.getTime() + HOUR) + row.slot.bufferMin * 60000 > startAt.getTime());
      if (conflict || sessionConflict) fail("TRAINER_CONFLICT");
    }
    if (learnerId && learnerId !== row.learnerId) {
      const learner = await tx.user.findUnique({ where: { id: learnerId } });
      if (!learner || learner.role !== "learner" || learner.isDisabled || learner.deletedAt) fail("INVALID_LEARNER", 400);
    }
    // This link lets the trainer write the learner's placement report, so each
    // change is recorded together with the change itself.
    if (data.learnerId !== undefined && (learnerId ?? null) !== (row.learnerId ?? null) && actorId) {
      await tx.audit.create({ data: { actorId, action: learnerId ? "trial_learner_link" : "trial_learner_unlink", entity: "TrialBooking", entityId: null, meta: { bookingId: id, trainerId, learnerId: learnerId ?? row.learnerId, previousLearnerId: row.learnerId ?? null } } });
    }
    let effects = null;
    if (status === "CANCELLED" && row.status !== "CANCELLED") {
      await tx.trialSlot.update({ where: { id: row.slotId }, data: { reservedCount: { decrement: 1 } } });
      if (live) effects = { cancelled: { session: await tx.session.update({ where: { id: live.id }, data: { status: "canceled" } }), learnerId: row.learnerId, trainerId: row.trainerId, by: actorId } };
    } else if (live && trainerId !== row.trainerId) {
      await lockSchedulingResources(tx, { teacherId: trainerId });
      effects = { reassigned: { session: await tx.session.update({ where: { id: live.id }, data: { teacherId: trainerId } }), learnerId: row.learnerId, previousTrainerId: row.trainerId, trainerId, by: actorId } };
    }
    const include = { ...withSession, trainer: { select: { id: true, name: true } }, learner: { select: { id: true, name: true, email: true } } };
    const updated = await tx.trialBooking.update({ where: { id }, data: { status, trainerId: status === "CANCELLED" ? null : trainerId, ...(data.learnerId !== undefined ? { learnerId } : {}), ...(data.notes !== undefined ? { notes: data.notes } : {}), ...(!ACTIVE_STATUSES.includes(status) ? { activePhone: null } : {}) }, include });
    if (!makeSession) return withEffects(updated, effects);
    const attached = await attachSession(tx, updated);
    if (attached.effects.waiting) fail(attached.effects.waiting === "SCHEDULE_CLASH" ? "SCHEDULE_CLASH" : "LEARNER_REQUIRED");
    effects = attached.effects.booked ? { booked: { ...attached.effects.booked, by: actorId } } : null;
    return withEffects(await tx.trialBooking.findUnique({ where: { id }, include }), effects);
  }, db);
}

// Brings a trial booking in line with its classroom session after the session
// changed somewhere else (cancelled, deleted, the learner left it, or it got
// another trainer or learner). Pass the session's id, or the booking's id when
// the session was deleted. Run it after the session change is saved.
export async function followTrialSession({ sessionId = null, bookingId = null }, db = prisma) {
  if (!sessionId && !bookingId) return null;
  return mutateTrial(async (tx) => {
    const row = await tx.trialBooking.findFirst({ where: bookingId ? { id: bookingId } : { sessionId }, include: { session: { select: { status: true, teacherId: true, userId: true, participants: { select: { userId: true, status: true } } } } } });
    if (!row || !ACTIVE_STATUSES.includes(row.status)) return null;
    const session = row.session;
    const learnerLeft = session && row.learnerId && session.participants.some((p) => p.userId === row.learnerId && p.status === "canceled");
    if (!session || session.status === "canceled" || learnerLeft) {
      await tx.trialSlot.update({ where: { id: row.slotId }, data: { reservedCount: { decrement: 1 } } });
      return tx.trialBooking.update({ where: { id: row.id }, data: { status: "CANCELLED", activePhone: null, trainerId: null } });
    }
    const data = {
      ...(session.teacherId && session.teacherId !== row.trainerId ? { trainerId: session.teacherId } : {}),
      ...(session.userId && session.userId !== row.learnerId ? { learnerId: session.userId } : {}),
    };
    return Object.keys(data).length ? tx.trialBooking.update({ where: { id: row.id }, data }) : null;
  }, db);
}
// For session routes: the session change is already saved, so a failure here
// is logged and never undoes it.
export function followTrialSessionQuietly(ids, db = prisma) {
  return followTrialSession(ids, db).catch((err) => { logger.error({ err, ...ids }, "Could not update the trial booking for this session"); return null; });
}


// ── Availability (admin) ────────────────────────────────────────────────────
const MAX_ROWS_PER_CHANGE = 1500;
async function activeTrainers(tx, ids) {
  if (!ids.length) return;
  const found = await tx.user.findMany({ where: { id: { in: ids }, role: "teacher", isDisabled: false }, select: { id: true } });
  if (found.length !== new Set(ids).size) fail("INVALID_TRAINER", 400);
}
// Rows that start together must share length and buffer, because the public
// page shows that start time once.
function sameShape(rows, slot) {
  if (rows.some((r) => +r.endAt !== +slot.endAt || r.bufferMin !== slot.bufferMin)) fail("SLOT_DURATION_CONFLICT");
}
// A trainer cannot be in two trial times at once (buffers included).
function overlaps(rows, trainerId, slot, exceptId) {
  return rows.some((r) => r.trainerId === trainerId && r.id !== exceptId
    && +r.startAt < +slot.endAt + slot.bufferMin * 60000 && +r.endAt + r.bufferMin * 60000 > +slot.startAt);
}
async function nearby(tx, from, to) {
  return tx.trialSlot.findMany({ where: { startAt: { gte: new Date(+from - 3 * HOUR), lte: new Date(+to + 3 * HOUR) } } });
}
function within90Days(slots) {
  if (slots.some((s) => s.startAt <= new Date() || s.startAt > new Date(Date.now() + 90 * 86400000))) fail("INVALID_DATE", 400);
}

// Adds the same hours on one or more dates, either with no trainer (places as
// given) or once per chosen trainer (one place each). A trainer who already has
// that exact time is skipped instead of failing the whole request.
export async function addSlots(input, db = prisma) {
  const trainerIds = [...new Set(input.trainerIds || [])];
  const generated = [...new Set(input.dates)].flatMap((date) => generateSlots({ ...input, date }));
  within90Days(generated);
  if (generated.length * Math.max(1, trainerIds.length) > MAX_ROWS_PER_CHANGE) fail("TOO_MANY_TIMES", 400);
  return mutateTrial(async (tx) => {
    await activeTrainers(tx, trainerIds);
    const starts = generated.map((g) => +g.startAt);
    const rows = await nearby(tx, Math.min(...starts), Math.max(...starts));
    const creates = [], increments = new Map(), reopen = new Set(); let skipped = 0;
    for (const slot of generated) {
      const same = rows.filter((r) => +r.startAt === +slot.startAt);
      sameShape(same, slot);
      if (!trainerIds.length) {
        const existing = same.find((r) => r.trainerId === null);
        if (!existing) { const row = { ...slot, trainerId: null, id: -creates.length - 1 }; creates.push(row); rows.push(row); continue; }
        const extra = (increments.get(existing.id) || 0) + slot.capacity;
        if (existing.capacity + extra > 100) fail("CAPACITY_LIMIT");
        increments.set(existing.id, extra);
        continue;
      }
      for (const trainerId of trainerIds) {
        const existing = same.find((r) => r.trainerId === trainerId);
        if (existing) { skipped++; if (existing.enabled === false) reopen.add(existing.id); continue; }
        if (overlaps(rows, trainerId, slot)) fail("TRAINER_SLOT_OVERLAP");
        const row = { ...slot, capacity: 1, trainerId, id: -creates.length - 1 }; creates.push(row); rows.push(row);
      }
    }
    if (creates.length) await tx.trialSlot.createMany({ data: creates.map(({ id: _id, ...row }) => row) });
    for (const [id, by] of increments) await tx.trialSlot.update({ where: { id }, data: { capacity: { increment: by }, enabled: true } });
    if (reopen.size) await tx.trialSlot.updateMany({ where: { id: { in: [...reopen] } }, data: { enabled: true } });
    return { added: creates.length + increments.size, skipped };
  }, db);
}

// Copies a day's open times (with their trainers and places) to other dates.
// Any clash on a target date cancels the whole copy.
export async function copyDays({ source, targets }, db = prisma) {
  const fmtDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" });
  const fmtTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const dayStart = new Date(+localToInstant(source, "12:00") - 14 * HOUR);
  return mutateTrial(async (tx) => {
    const sources = (await tx.trialSlot.findMany({ where: { startAt: { gte: dayStart, lt: new Date(+dayStart + 28 * HOUR) }, enabled: true } }))
      .filter((s) => fmtDate.format(s.startAt) === source);
    if (!sources.length) fail("NO_SOURCE_SLOTS", 400);
    const planned = [...new Set(targets)].filter((t) => t !== source).flatMap((target) => sources.map((s) => {
      const startAt = localToInstant(target, fmtTime.format(s.startAt));
      return { startAt, endAt: new Date(+startAt + (+s.endAt - +s.startAt)), bufferMin: s.bufferMin, capacity: s.capacity, trainerId: s.trainerId };
    }));
    if (!planned.length) fail("INVALID_DATE", 400);
    within90Days(planned);
    if (planned.length > MAX_ROWS_PER_CHANGE) fail("TOO_MANY_TIMES", 400);
    const starts = planned.map((p) => +p.startAt);
    const rows = await nearby(tx, Math.min(...starts), Math.max(...starts));
    for (const slot of planned) {
      const same = rows.filter((r) => +r.startAt === +slot.startAt);
      if (same.some((r) => r.trainerId === slot.trainerId)) fail("TARGET_DAY_CONFLICT");
      sameShape(same, slot);
      if (slot.trainerId && overlaps(rows, slot.trainerId, slot)) fail("TRAINER_SLOT_OVERLAP");
      rows.push({ ...slot, id: -rows.length - 1 });
    }
    await tx.trialSlot.createMany({ data: planned });
    return planned.length;
  }, db);
}

// Delete, close or reopen many times at once. A time that has ever had a
// booking is kept, because the booking history points to it; close it instead.
export async function bulkSlots({ ids, action }, db = prisma) {
  return mutateTrial(async (tx) => {
    if (action !== "delete") {
      const result = await tx.trialSlot.updateMany({ where: { id: { in: ids } }, data: { enabled: action === "open" } });
      return { changed: result.count, kept: 0 };
    }
    const rows = await tx.trialSlot.findMany({ where: { id: { in: ids } }, select: { id: true, _count: { select: { bookings: true } } } });
    const free = rows.filter((r) => r._count.bookings === 0).map((r) => r.id);
    if (free.length) await tx.trialSlot.deleteMany({ where: { id: { in: free } } });
    return { changed: free.length, kept: rows.length - free.length };
  }, db);
}

export async function editTrialSlot(slotId, input, db = prisma) {
  return mutateTrial(async (tx) => {
    const slot = await tx.trialSlot.findUnique({ where: { id: slotId } });
    if (!slot) fail("SLOT_UNAVAILABLE", 404);
    const trainerId = input.trainerId === undefined ? slot.trainerId : input.trainerId;
    const capacity = input.capacity ?? (trainerId && !slot.trainerId ? 1 : slot.capacity);
    if (capacity < slot.reservedCount) fail("CAPACITY_BELOW_BOOKINGS");
    if (trainerId && capacity !== 1) fail("TRAINER_ONE_PLACE", 400);
    const data = { capacity, trainerId, ...(input.enabled !== undefined ? { enabled: input.enabled } : {}) };
    let next = { startAt: slot.startAt, endAt: slot.endAt, bufferMin: slot.bufferMin };
    if (input.schedule) {
      const { date, startTime, durationMin, bufferMin } = input.schedule;
      const startAt = localToInstant(date, startTime);
      next = { startAt, endAt: new Date(+startAt + durationMin * 60000), bufferMin };
    }
    const moved = +next.startAt !== +slot.startAt || +next.endAt !== +slot.endAt || next.bufferMin !== slot.bufferMin;
    if (moved || trainerId !== slot.trainerId) {
      if (trainerId !== slot.trainerId) await activeTrainers(tx, trainerId ? [trainerId] : []);
      if (moved && (next.startAt <= new Date() || next.startAt > new Date(Date.now() + 90 * 86400000))) fail("INVALID_DATE", 400);
      const occupied = await tx.trialBooking.findMany({ where: { slotId, status: { not: "CANCELLED" } } });
      if (occupied.some((b) => !ACTIVE_STATUSES.includes(b.status)) || (occupied.length && slot.startAt <= new Date())) fail("PAST_SLOT_LOCKED");
      // A booking with its classroom session is moved from the booking itself,
      // so the learner and trainer are told.
      if (occupied.some((b) => b.sessionId && ACTIVE_STATUSES.includes(b.status))) fail("SCHEDULED_BOOKINGS");
      if (occupied.length && !input.acknowledgeBookings) fail("BOOKED_SLOT_CONFIRMATION_REQUIRED");
      const rows = await nearby(tx, next.startAt, next.startAt);
      const same = rows.filter((r) => r.id !== slotId && +r.startAt === +next.startAt);
      if (same.some((r) => r.trainerId === trainerId)) fail("SLOT_TIME_EXISTS");
      sameShape(same, next);
      if (trainerId && overlaps(rows, trainerId, next, slotId)) fail("TRAINER_SLOT_OVERLAP");
      // Changing an occupied time is an explicit admin step: its bookings move
      // with it, go back to Reserved and take the time's trainer.
      if (occupied.length) await tx.trialBooking.updateMany({ where: { slotId, status: { in: ACTIVE_STATUSES } }, data: { status: "RESERVED", trainerId } });
      Object.assign(data, next);
    }
    return tx.trialSlot.update({ where: { id: slotId }, data });
  }, db);
}
