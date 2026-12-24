import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { requireAdmin, requireAuth, isSessionInvalidatedByPasswordChange } from "../middleware/auth-helpers.js";
import { createRedisRateLimiter } from "../services/rateLimitService.js";
import { notifyAdmins, ADMIN_ALERT_TYPES } from "../services/adminAlertsService.js";
import { enqueueEmail } from "../services/emailService.js";
import { logger } from "../lib/logger.js";
import { trialsToLink } from "../services/placementReportAccess.js";
import { trialJoinUrl } from "../services/trialJoinLinks.js";
import { freeSessionOpen } from "../services/freeSessionOpen.js";
import { adminTrialBookingEmail, formatTrialPhone } from "../services/emailTemplates.js";
import { sendBookingNotifications, sendCancellationNotifications, sendSessionUpdatedNotifications, sendTeacherAssignmentNotifications } from "../services/notificationsService.js";
import { settings, mutateTrial, reserveTrial, changeTrial, changeOwnTrial, learnerTrial, findManaged, publicBooking, generateSlots, fail, updateAdminBooking, learnerMatches, editTrialSlot, UNCHANGED, EFFECTS, lookupInvite, reserveInvite, createInvite, setInviteActive, adminInvite, publicTimes, addSlots, copyDays, bulkSlots, withoutBusyTrainers, trainerSessions, trainerBusy } from "../services/trialBookings.js";

const router = Router();
const token = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.number().int().positive();
const timezone = z.string().max(80).refine((v) => { try { new Intl.DateTimeFormat("en", { timeZone: v }); return true; } catch { return false; } });
const configSchema = z.object({ leadHours: z.number().int().min(0).max(168), horizonDays: z.number().int().min(1).max(90), durationMin: z.number().int().min(15).max(120), bufferMin: z.number().int().min(0).max(60) }).strict();
const bookingSchema = z.object({ token, slotId: id, name: z.string().trim().min(2).max(120), phone: z.string().regex(/^\+[1-9]\d{7,14}$/), locale: z.enum(["en", "ar"]), timezone, website: z.string().max(0).optional() }).strict();
const generateSchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), durationMin: configSchema.shape.durationMin, bufferMin: configSchema.shape.bufferMin, capacity: z.number().int().min(1).max(100) }).strict();
const readLimiter = createRedisRateLimiter({ scope: "trial-read", windowMs: 60000, limit: 100, keyBuilder: (req) => req.ip || "unknown", message: { code: "RATE_LIMITED" } });
const writeLimiter = createRedisRateLimiter({ scope: "trial-write", windowMs: 15 * 60000, limit: 15, keyBuilder: (req) => req.ip || "unknown", message: { code: "RATE_LIMITED" } });
const parse = (schema, value) => { const result = schema.safeParse(value); if (!result.success) fail("INVALID_INPUT", 400); return result.data; };
const noStore = (_req, res, next) => { res.set("Cache-Control", "private, no-store"); next(); };
router.use(["/trial-bookings", "/admin/trial-bookings"], noStore);

// Tells the team. `effects` says what happened to the trial's classroom session.
async function notify(booking, action, effects = null) {
  const trainer = await prisma.trialBooking.findUnique({ where: { id: booking.id }, select: { trainer: { select: { name: true } } } }).then((row) => row?.trainer?.name).catch(() => null);
  const scheduled = Boolean(effects?.booked || effects?.moved || effects?.cancelled);
  const kind = action === "reserved" ? (effects?.booked ? "booked" : "waiting") : action;
  const email = adminTrialBookingEmail({ booking, action: kind, trainerName: trainer, scheduled, reason: effects?.waiting });
  const when = new Date(booking.slot.startAt).toLocaleString("en-GB", { timeZone: "Africa/Cairo", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hourCycle: "h12" });
  // Time and number first, name last: a right-to-left name cannot reorder the rest.
  const body = `${when} (Cairo) · ${formatTrialPhone(booking.phone)} · ${booking.name}`;
  const title = { booked: "New trial booked", waiting: "New trial needs a trainer or account", rescheduled: "Trial moved", cancelled: "Trial cancelled" }[kind] || "Trial update";
  const results = await Promise.allSettled([
    notifyAdmins({ type: ADMIN_ALERT_TYPES.LEAD, title, body, adminPath: "/admin/free-sessions?tab=bookings", data: { trialBookingId: booking.id }, email: "none" }),
    enqueueEmail(process.env.ADMIN_NOTIFICATION_EMAIL || "support@speexify.com", email.subject, email.html, { eventType: `trial_${action}`, locale: "en" }),
  ]);
  for (const result of results) if (result.status === "rejected") logger.error({ err: result.reason, bookingId: booking.id }, "Trial notification failed; booking remains saved");
}

// Tells the learner and the trainer what happened to the trial's classroom
// session: the same emails and notices as any session booked, moved,
// reassigned or cancelled. Reminders then follow from the session itself.
async function announce(effects, actorId = null) {
  if (!effects) return;
  try {
    if (effects.cancelled) {
      const { session, learnerId, trainerId, by } = effects.cancelled;
      await sendCancellationNotifications({ session, learnerIds: learnerId ? [learnerId] : [], teacherId: trainerId, canceledBy: by ?? actorId ?? learnerId, refunded: false });
    }
    if (effects.booked) {
      const { session, learnerId, trainerId, by } = effects.booked;
      await sendBookingNotifications({ session, learnerIds: [learnerId], teacherId: trainerId, bookedBy: by ?? actorId ?? learnerId });
    }
    if (effects.moved) {
      const { session, learnerId, previousStartAt, previousTrainerId } = effects.moved;
      const newTrainer = previousTrainerId !== session.teacherId;
      // A new trainer gets the "assigned to you" email (with the new time); the
      // learner and an unchanged trainer get the "time changed" one.
      if (newTrainer) await sendTeacherAssignmentNotifications({ session, learnerIds: [learnerId], previousTeacherId: previousTrainerId, teacherId: session.teacherId, changedBy: actorId ?? learnerId });
      await sendSessionUpdatedNotifications({ session, previousStartAt, learnerIds: [learnerId], teacherId: newTrainer ? null : session.teacherId });
    }
    if (effects.reassigned) {
      const { session, learnerId, previousTrainerId, trainerId, by } = effects.reassigned;
      await sendTeacherAssignmentNotifications({ session, learnerIds: learnerId ? [learnerId] : [], previousTeacherId: previousTrainerId, teacherId: trainerId, changedBy: by ?? actorId });
    }
  } catch (err) {
    logger.error({ err }, "Trial session notifications failed; the change is saved");
  }
}

// The learner account signed in on this browser, if any. A booking made while
// signed in is linked to it, so the team never has to link it by hand.
async function signedInLearner(req) {
  const id = req.session?.user?.id;
  if (!id) return null;
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, role: true, phone: true, isDisabled: true, deletedAt: true, passwordChangedAt: true } });
  if (!user || user.role !== "learner" || user.isDisabled || user.deletedAt || isSessionInvalidatedByPasswordChange(req, user)) return null;
  return user;
}
// An account made with Google has no phone yet: keep the one given for the trial.
async function keepPhone(learner, phone) {
  if (learner && !learner.phone) await prisma.user.update({ where: { id: learner.id }, data: { phone } }).catch((err) => logger.warn({ err }, "Could not save trial phone on account"));
}

router.get("/trial-bookings/availability", readLimiter, async (_req, res) => {
  const config = await settings();
  const now = Date.now();
  const slots = await prisma.trialSlot.findMany({ where: { enabled: true, startAt: { gte: new Date(now + config.leadHours * 3600000), lte: new Date(now + config.horizonDays * 86400000) } }, orderBy: { startAt: "asc" }, take: 10000 });
  // A trainer's time is hidden while they have another session then (a course lesson, say).
  res.json({ settings: config, slots: publicTimes(await withoutBusyTrainers(prisma, slots)) });
});
router.post("/trial-bookings", writeLimiter, async (req, res) => {
  const input = parse(bookingSchema, req.body);
  const learner = await signedInLearner(req);
  const result = await reserveTrial({ ...input, learnerId: learner?.id });
  if (result.created) { await keepPhone(learner, input.phone); await announce(result.effects); await notify(result.booking, "reserved", result.effects); }
  res.status(result.created ? 201 : 200).json(result.booking);
});
router.post("/trial-bookings/lookup", readLimiter, async (req, res) => {
  const input = parse(z.object({ token }).strict(), req.body);
  res.json(publicBooking(await findManaged(prisma, input.token)));
});
router.post("/trial-bookings/invite", readLimiter, async (req, res) => {
  const input = parse(z.object({ token }).strict(), req.body);
  res.json(await lookupInvite(input.token));
});
router.post("/trial-bookings/invite/reserve", writeLimiter, async (req, res) => {
  const input = parse(z.object({ token, slotId: id, timezone }).strict(), req.body);
  const learner = await signedInLearner(req);
  const result = await reserveInvite({ ...input, learnerId: learner?.id });
  if (result.created) { await keepPhone(learner, result.booking.phone); await announce(result.effects); await notify(result.booking, "reserved", result.effects); }
  res.status(result.created ? 201 : 200).json(result.booking);
});
router.post("/trial-bookings/change", writeLimiter, async (req, res) => {
  const input = parse(z.discriminatedUnion("action", [z.object({ token, action: z.literal("cancel") }).strict(), z.object({ token, action: z.literal("reschedule"), slotId: id }).strict()]), req.body);
  const booking = await changeTrial(input);
  if (!booking[UNCHANGED]) { await announce(booking[EFFECTS]); await notify(booking, input.action === "cancel" ? "cancelled" : "rescheduled", booking[EFFECTS]); }
  res.json(booking);
});
// The signed-in learner's own free session (dashboard and booking page).
// `canBook`: none booked yet, no session and no plan, so the app offers it;
// `phone`: the account's number, to fill in when they book.
router.get("/trial-bookings/mine", requireAuth, async (req, res) => {
  if (req.user.role !== "learner") return res.json({ booking: null, canBook: false, phone: null });
  const [booking, me] = await Promise.all([
    learnerTrial(req.user.id),
    prisma.user.findUnique({ where: { id: req.user.id }, select: { id: true, phone: true } }),
  ]);
  const canBook = !booking && Boolean(me) && (await freeSessionOpen(prisma, [me])).has(me.id);
  res.json({ booking, canBook, phone: me?.phone || null });
});
router.post("/trial-bookings/mine/change", requireAuth, writeLimiter, async (req, res) => {
  const input = parse(z.discriminatedUnion("action", [z.object({ bookingId: z.string().uuid(), action: z.literal("cancel") }).strict(), z.object({ bookingId: z.string().uuid(), action: z.literal("reschedule"), slotId: id }).strict()]), req.body);
  const booking = await changeOwnTrial({ ...input, learnerId: req.user.id });
  if (!booking[UNCHANGED]) { await announce(booking[EFFECTS], req.user.id); await notify(booking, input.action === "cancel" ? "cancelled" : "rescheduled", booking[EFFECTS]); }
  res.json(booking);
});
router.use("/admin/trial-bookings", requireAuth, requireAdmin);
router.get("/admin/trial-bookings", async (req, res) => {
  const query = parse(z.object({ q: z.string().max(120).default(""), status: z.enum(["", "RESERVED", "CONFIRMED", "COMPLETED", "CANCELLED", "NO_SHOW"]).default(""), from: z.string().datetime().optional(), to: z.string().datetime().optional(), page: z.coerce.number().int().min(0).max(100000).default(0), export: z.enum(["1"]).optional(), needsLink: z.enum(["1"]).optional() }), req.query);
  const filters = { ...(query.status ? { status: query.status } : {}), ...(query.q ? { OR: [{ name: { contains: query.q, mode: "insensitive" } }, { phone: { contains: query.q } }] } : {}), ...((query.from || query.to) ? { slot: { startAt: { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lt: new Date(query.to) } : {}) } } } : {}) };
  // "To link": trials that took place but aren't on a learner account yet (the date range doesn't apply).
  const where = query.needsLink ? { AND: [{ ...filters, slot: undefined }, trialsToLink(new Date())] } : filters;
  const [items, total] = await Promise.all([
    prisma.trialBooking.findMany({ where, orderBy: [{ slot: { startAt: "asc" } }, { createdAt: "asc" }], skip: query.export ? 0 : query.page * 30, take: query.export ? 10000 : 30, omit: { tokenHash: true }, include: { slot: true, session: { select: { id: true, startAt: true, endAt: true, status: true } }, trainer: { select: { id: true, name: true } }, learner: { select: { id: true, name: true, email: true } } } }),
    prisma.trialBooking.count({ where }),
  ]);
  if (query.export) {
    if (total > 10000) fail("EXPORT_TOO_LARGE", 400);
    // Prefix formula-like values, including international phone numbers.
    const cell = (value) => `"${String(value ?? "").replace(/^[\s]*[=+@-]/, (s) => `'${s}`).replaceAll('"', '""')}"`;
    const rows = [["Reference", "Date/time (Cairo)", "Name", "Phone", "Trainer", "Status", "Notes"], ...items.map((b) => [b.id, b.slot.startAt.toLocaleString("en-GB", { timeZone: "Africa/Cairo" }), b.name, b.phone, b.trainer?.name || "", b.status, b.notes])];
    return res.type("text/csv").attachment("trial-bookings.csv").send("\uFEFF" + rows.map((row) => row.map(cell).join(",")).join("\r\n"));
  }
  // The learner's no-sign-in join link, for the team to send on WhatsApp.
  const joinUrl = (b) => (b.session?.status === "scheduled" && b.learnerId ? trialJoinUrl(b.session.id, b.learnerId, b.locale === "ar" ? "ar" : "en", "shared") : null);
  res.json({ items: items.map((b) => ({ ...b, joinUrl: joinUrl(b) })), total });
});
router.get("/admin/trial-bookings/invites", async (req, res) => {
  const query = parse(z.object({ q: z.string().max(120).default("") }), req.query);
  const where = query.q ? { OR: [{ name: { contains: query.q, mode: "insensitive" } }, { phone: { contains: query.q } }] } : {};
  const rows = await prisma.trialInvite.findMany({ where, orderBy: { createdAt: "desc" }, take: 200, include: { booking: { include: { slot: true } } } });
  const now = new Date();
  res.json({ items: rows.map((row) => adminInvite(row, now)) });
});
router.post("/admin/trial-bookings/invites", async (req, res) => {
  const input = parse(z.object({ name: z.string().trim().min(2).max(120), phone: bookingSchema.shape.phone, locale: z.enum(["en", "ar"]), days: z.number().int().min(1).max(60).optional() }).strict(), req.body);
  res.status(201).json(await createInvite(input));
});
router.patch("/admin/trial-bookings/invites/:id", async (req, res) => {
  const inviteId = parse(z.string().uuid(), req.params.id);
  const input = parse(z.object({ active: z.boolean() }).strict(), req.body);
  res.json(await setInviteActive(inviteId, input.active));
});
router.get("/admin/trial-bookings/setup", async (_req, res) => {
  const [config, slots, trainers] = await Promise.all([settings(), prisma.trialSlot.findMany({ where: { startAt: { gte: new Date(Date.now() - 86400000), lte: new Date(Date.now() + 90 * 86400000) } }, orderBy: [{ startAt: "asc" }, { trainerId: "asc" }], take: 10000, include: { trainer: { select: { id: true, name: true } }, bookings: { where: { status: { not: "CANCELLED" } }, select: { id: true, name: true, status: true } }, _count: { select: { bookings: true } } } }), prisma.user.findMany({ where: { role: "teacher", isDisabled: false }, select: { id: true, name: true }, orderBy: { name: "asc" } })]);
  // Marks trainer times that are closed because the trainer has a session then.
  const sessions = await trainerSessions(prisma, slots);
  res.json({ settings: config, slots: slots.map((slot) => ({ ...slot, busy: trainerBusy(slot, sessions) })), trainers });
});
router.put("/admin/trial-bookings/settings", async (req, res) => {
  const data = parse(configSchema, req.body);
  res.json(await mutateTrial((tx) => tx.trialBookingSettings.upsert({ where: { id: 1 }, update: data, create: { id: 1, ...data } })));
});
const dates = z.array(generateSchema.shape.date).min(1).max(92);
const trainerIds = z.array(id).max(20);
router.post("/admin/trial-bookings/slots", async (req, res) => {
  // `date` is accepted too, so a page loaded before this release keeps working.
  const { date, dates: list, trainerIds: trainers = [], ...rest } = parse(generateSchema.omit({ date: true }).extend({ date: generateSchema.shape.date.optional(), dates: dates.optional(), trainerIds: trainerIds.optional() }).strict(), req.body);
  if (!date && !list) fail("INVALID_INPUT", 400);
  res.status(201).json(await addSlots({ ...rest, dates: list || [date], trainerIds: trainers }));
});
router.post("/admin/trial-bookings/copy-day", async (req, res) => {
  const input = parse(z.object({ source: generateSchema.shape.date, target: generateSchema.shape.date.optional(), targets: dates.optional() }).strict(), req.body);
  const targets = input.targets || (input.target ? [input.target] : []);
  if (!targets.length) fail("INVALID_DATE", 400);
  res.json({ added: await copyDays({ source: input.source, targets }) });
});
router.post("/admin/trial-bookings/slots/bulk", async (req, res) => {
  const input = parse(z.object({ ids: z.array(id).min(1).max(2000), action: z.enum(["delete", "close", "open"]) }).strict(), req.body);
  res.json(await bulkSlots(input));
});
router.patch("/admin/trial-bookings/slots/:id", async (req, res) => {
  const slotId = parse(id, Number(req.params.id));
  const data = parse(z.object({
    capacity: z.number().int().min(1).max(100).optional(), enabled: z.boolean().optional(), trainerId: id.nullable().optional(),
    acknowledgeBookings: z.boolean().optional(),
    schedule: z.object({ date: generateSchema.shape.date, startTime: generateSchema.shape.startTime, durationMin: configSchema.shape.durationMin, bufferMin: configSchema.shape.bufferMin }).strict().optional(),
  }).strict(), req.body);
  const result = await editTrialSlot(slotId, data);
  res.json(result);
});
router.get("/admin/trial-bookings/:id/learners", async (req, res) => {
  const bookingId = parse(z.string().uuid(), req.params.id);
  const { q } = parse(z.object({ q: z.string().max(120).default("") }), req.query);
  res.json({ items: await learnerMatches(bookingId, q) });
});
router.patch("/admin/trial-bookings/:id", async (req, res) => {
  const bookingId = parse(z.string().uuid(), req.params.id);
  const data = parse(z.object({ status: z.enum(["RESERVED", "CONFIRMED", "COMPLETED", "CANCELLED", "NO_SHOW"]).optional(), trainerId: id.nullable().optional(), learnerId: id.nullable().optional(), notes: z.string().max(2000).optional() }).strict(), req.body);
  const row = await updateAdminBooking(bookingId, data, undefined, { actorId: req.user.id });
  await announce(row[EFFECTS], req.user.id);
  const { tokenHash: _hash, ...safe } = row;
  res.json(safe);
});
router.use((error, _req, res, next) => {
  if (!error.code || !error.status) return next(error);
  res.status(error.status).json({ code: error.code });
});
export default router;
