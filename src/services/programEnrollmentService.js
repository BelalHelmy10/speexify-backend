// src/services/programEnrollmentService.js
//
// Programs sold in installments. A program (a stage such as A2.1, or a custom
// course) has one agreed price split into 1 to 12 installments. Each
// installment pays for a block of sessions and is due before that block
// starts: once the block's first session is booked, its date is the due date;
// until then the planned date counts.
//
// What has been paid toward each installment is never stored: payments are
// spread over the installments oldest first, every time, so a partial payment,
// a payment covering two installments, a void or a waiver all just work.
//
// Activating a program gives the learner its sessions as credits (a
// UserPackage of the hidden "program" package), so every booking counts
// toward the program without anyone keeping count.

const DAY_MS = 24 * 60 * 60 * 1000;

export const DUE_SOON_DAYS = 7;
export const PROGRAM_PACKAGE_KEY = "program";
export const PAYMENT_METHODS = Object.freeze(["cash", "instapay", "vodafone_cash", "bank_transfer", "card", "other"]);
export const ENROLLMENT_STATUSES = Object.freeze(["pending", "active", "paused", "completed", "canceled"]);
export const FORMAT_LESSON_TYPES = Object.freeze({ "1on1": "ONE_ON_ONE", group: "GROUP" });

/** Status actions: where each may start from and where it leads. */
export const STATUS_ACTIONS = Object.freeze({
  activate: { from: ["pending"], to: "active" },
  pause: { from: ["active"], to: "paused" },
  resume: { from: ["paused"], to: "active" },
  complete: { from: ["active", "paused"], to: "completed" },
  reopen: { from: ["completed"], to: "active" },
  cancel: { from: ["pending", "active", "paused"], to: "canceled" },
});

// The credits follow the program: a paused, completed or canceled program's
// sessions can't be booked (bookings only draw on "active" packages).
const PACKAGE_STATUS_FOR = { active: "active", paused: "paused", completed: "completed", canceled: "canceled" };

// Only programs still to be paid for and taught raise "overdue" and "due soon".
const TRACKED_STATUSES = new Set(["pending", "active"]);

export class ProgramError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ─── Pure rules ─────────────────────────────────────────────────────────────

/**
 * Split a price into equal installments, each before an equal block of
 * sessions. Amounts are whole pounds; the last takes what's left so they add
 * up exactly. Planned due dates follow the pace from the start date.
 */
export function buildInstallmentPlan({ priceCents, paymentsCount, sessionsTotal, startDate, perWeek = 2 }) {
  const count = Math.max(1, Math.min(paymentsCount, sessionsTotal));
  const base = Math.floor(priceCents / count / 100) * 100;
  const block = Math.floor(sessionsTotal / count);
  const start = new Date(startDate);
  return Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    const fromSession = index * block + 1;
    const toSession = number === count ? sessionsTotal : number * block;
    const weeksIn = (fromSession - 1) / Math.max(1, perWeek);
    return {
      number,
      amountCents: number === count ? priceCents - base * (count - 1) : base,
      fromSession,
      toSession,
      dueDate: new Date(start.getTime() + Math.round(weeksIn * 7) * DAY_MS),
    };
  });
}

const timeOf = (value) => new Date(value).getTime();

/**
 * Everything the admin sees about one program, worked out from its rows.
 * `sessions` are the bookings drawn on the program's credits.
 */
export function summarizeProgram({ enrollment, installments = [], payments = [], learner = null, userPackage = null, sessions = [] }, now = new Date()) {
  const nowMs = timeOf(now);
  const soonMs = nowMs + DUE_SOON_DAYS * DAY_MS;
  const tracked = TRACKED_STATUSES.has(enrollment.status);
  const before = enrollment.sessionsBefore || 0;

  const live = payments.filter((p) => !p.voidedAt);
  const paidCents = live.reduce((sum, p) => sum + p.amountCents, 0);
  const booked = sessions
    .filter((s) => s.status !== "canceled")
    .sort((a, b) => timeOf(a.startAt) - timeOf(b.startAt) || a.id - b.id);

  let unallocated = paidCents;
  const rows = [...installments]
    .sort((a, b) => a.number - b.number)
    .map((inst) => {
      const waived = Boolean(inst.waivedAt);
      const paid = waived ? 0 : Math.min(inst.amountCents, unallocated);
      if (!waived) unallocated -= paid;
      const remaining = waived ? 0 : inst.amountCents - paid;
      // The block's first session, if it is already booked (sessions done
      // before tracking began have no booking here).
      const first = inst.fromSession > before ? booked[inst.fromSession - before - 1] : null;
      const dueAt = first ? new Date(first.startAt) : new Date(inst.dueDate);
      const overdue = tracked && remaining > 0 && dueAt.getTime() <= nowMs;
      const dueSoon = tracked && remaining > 0 && !overdue && dueAt.getTime() <= soonMs;
      return {
        id: inst.id,
        number: inst.number,
        amountCents: inst.amountCents,
        paidCents: paid,
        remainingCents: remaining,
        fromSession: inst.fromSession,
        toSession: inst.toSession,
        dueDate: inst.dueDate,
        dueAt,
        dueBySession: first ? { id: first.id, startAt: first.startAt, number: inst.fromSession } : null,
        state: waived ? "waived" : remaining === 0 ? "paid" : paid > 0 ? "partial" : "unpaid",
        overdue,
        dueSoon,
        waivedAt: inst.waivedAt || null,
        waivedReason: inst.waivedReason || null,
      };
    });

  const dueTotalCents = rows.reduce((sum, r) => sum + (r.state === "waived" ? 0 : r.amountCents), 0);
  const waivedCents = rows.reduce((sum, r) => sum + (r.state === "waived" ? r.amountCents : 0), 0);
  const overdueCents = rows.reduce((sum, r) => sum + (r.overdue ? r.remainingCents : 0), 0);
  const dueSoonCents = rows.reduce((sum, r) => sum + (r.dueSoon ? r.remainingCents : 0), 0);
  const outstandingCents = Math.max(0, dueTotalCents - paidCents);
  const next = rows.find((r) => r.remainingCents > 0) || null;
  const done = booked.filter((s) => s.status === "completed" || timeOf(s.endAt || s.startAt) <= nowMs).length;

  return {
    id: enrollment.id,
    title: enrollment.title,
    kind: enrollment.kind,
    stageId: enrollment.stageId || null,
    format: enrollment.format,
    lessonType: enrollment.lessonType,
    minutesPerSession: enrollment.minutesPerSession,
    perWeek: enrollment.perWeek,
    currency: enrollment.currency || "EGP",
    paymentsCount: rows.length,
    startDate: enrollment.startDate,
    status: enrollment.status,
    activatedAt: enrollment.activatedAt || null,
    endedAt: enrollment.endedAt || null,
    notes: enrollment.notes || "",
    createdAt: enrollment.createdAt,
    learner: learner
      ? { id: learner.id, name: learner.name || null, email: learner.email || null, phone: learner.phone || null, language: learner.language || null }
      : { id: enrollment.userId, name: null, email: null, phone: null, language: null },
    creditsStatus: userPackage?.status || null,
    money: {
      listPriceCents: enrollment.listPriceCents,
      priceCents: enrollment.priceCents,
      discountCents: Math.max(0, enrollment.listPriceCents - enrollment.priceCents),
      dueTotalCents,
      paidCents,
      outstandingCents,
      overpaidCents: Math.max(0, paidCents - dueTotalCents),
      overdueCents,
      dueSoonCents,
      waivedCents,
    },
    payState: paidCents >= dueTotalCents ? "paid" : paidCents > 0 ? "partial" : "unpaid",
    overdue: overdueCents > 0,
    dueSoon: dueSoonCents > 0,
    nextDue: next && {
      number: next.number,
      remainingCents: next.remainingCents,
      dueAt: next.dueAt,
      dueBySession: next.dueBySession,
      overdue: next.overdue,
      dueSoon: next.dueSoon,
    },
    progress: {
      total: enrollment.sessionsTotal,
      before,
      done: before + done,
      booked: before + booked.length,
      upcoming: booked.length - done,
    },
    lastPaymentAt: live.length ? live.reduce((last, p) => (timeOf(p.paidAt) > timeOf(last) ? p.paidAt : last), live[0].paidAt) : null,
    installments: rows,
  };
}

/** Totals and counts across programs, for the cards and filter chips. */
export function summarizeBook(programs) {
  const counts = { all: programs.length, pending: 0, active: 0, paused: 0, completed: 0, canceled: 0, paid: 0, partial: 0, unpaid: 0, overdue: 0, dueSoon: 0 };
  const money = { agreedCents: 0, collectedCents: 0, outstandingCents: 0, overdueCents: 0, dueSoonCents: 0 };
  for (const p of programs) {
    counts[p.status] = (counts[p.status] || 0) + 1;
    money.collectedCents += p.money.paidCents;
    if (p.status === "canceled") continue;
    counts[p.payState] += 1;
    if (p.overdue) counts.overdue += 1;
    if (p.dueSoon) counts.dueSoon += 1;
    money.agreedCents += p.money.dueTotalCents;
    money.outstandingCents += p.money.outstandingCents;
    money.overdueCents += p.money.overdueCents;
    money.dueSoonCents += p.money.dueSoonCents;
  }
  return { counts, money };
}

// ─── Loading ────────────────────────────────────────────────────────────────

const learnerSelect = { id: true, name: true, email: true, phone: true, language: true };

function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const k = row[key];
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(row);
  }
  return map;
}

/** Fetch the rows each program's summary needs, in a few batched queries. */
export async function hydratePrograms(db, enrollments) {
  if (!enrollments.length) return [];
  const ids = enrollments.map((e) => e.id);
  const userIds = [...new Set(enrollments.map((e) => e.userId))];
  const packIds = enrollments.map((e) => e.userPackageId).filter(Boolean);
  const [installments, payments, learners, packs, debits] = await Promise.all([
    db.programInstallment.findMany({ where: { enrollmentId: { in: ids } }, orderBy: { number: "asc" } }),
    db.programPayment.findMany({ where: { enrollmentId: { in: ids } }, orderBy: [{ paidAt: "asc" }, { id: "asc" }] }),
    db.user.findMany({ where: { id: { in: userIds } }, select: learnerSelect }),
    packIds.length
      ? db.userPackage.findMany({ where: { id: { in: packIds } }, select: { id: true, status: true, sessionsTotal: true, sessionsUsed: true } })
      : [],
    packIds.length
      ? db.creditDebit.findMany({ where: { userPackageId: { in: packIds }, reversedAt: null }, select: { sessionId: true, userPackageId: true } })
      : [],
  ]);
  const sessionIds = [...new Set(debits.map((d) => d.sessionId))];
  const sessions = sessionIds.length
    ? await db.session.findMany({
        where: { id: { in: sessionIds } },
        select: { id: true, title: true, startAt: true, endAt: true, status: true, teacherId: true },
      })
    : [];

  const installmentsBy = groupBy(installments, "enrollmentId");
  const paymentsBy = groupBy(payments, "enrollmentId");
  const learnerBy = new Map(learners.map((u) => [u.id, u]));
  const packBy = new Map(packs.map((p) => [p.id, p]));
  const sessionBy = new Map(sessions.map((s) => [s.id, s]));
  const sessionsByPack = new Map();
  for (const debit of debits) {
    const session = sessionBy.get(debit.sessionId);
    if (!session) continue;
    if (!sessionsByPack.has(debit.userPackageId)) sessionsByPack.set(debit.userPackageId, []);
    sessionsByPack.get(debit.userPackageId).push(session);
  }

  return enrollments.map((enrollment) => ({
    enrollment,
    installments: installmentsBy.get(enrollment.id) || [],
    payments: paymentsBy.get(enrollment.id) || [],
    learner: learnerBy.get(enrollment.userId) || null,
    userPackage: enrollment.userPackageId ? packBy.get(enrollment.userPackageId) || null : null,
    sessions: enrollment.userPackageId ? sessionsByPack.get(enrollment.userPackageId) || [] : [],
  }));
}

export async function listPrograms(db, { where = {}, now = new Date(), take = 2000 } = {}) {
  const enrollments = await db.programEnrollment.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take,
  });
  const hydrated = await hydratePrograms(db, enrollments);
  return hydrated.map((row) => summarizeProgram(row, now));
}

/** One program with its payments, sessions and history, for the detail panel. */
export async function getProgramDetail(db, id, now = new Date()) {
  const enrollment = await db.programEnrollment.findUnique({ where: { id } });
  if (!enrollment) return null;
  const [row] = await hydratePrograms(db, [enrollment]);
  const summary = summarizeProgram(row, now);

  const history = await db.audit.findMany({
    where: { entity: "ProgramEnrollment", entityId: id },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  const peopleIds = [
    ...row.sessions.map((s) => s.teacherId),
    ...row.payments.flatMap((p) => [p.recordedById, p.voidedById]),
    ...history.map((h) => h.actorId),
    enrollment.createdById,
  ].filter(Boolean);
  const people = peopleIds.length
    ? await db.user.findMany({ where: { id: { in: [...new Set(peopleIds)] } }, select: { id: true, name: true, email: true } })
    : [];
  const nameOf = (userId) => {
    const person = people.find((p) => p.id === userId);
    return person ? person.name || person.email : null;
  };

  const before = enrollment.sessionsBefore || 0;
  const sessions = row.sessions
    .filter((s) => s.status !== "canceled")
    .sort((a, b) => timeOf(a.startAt) - timeOf(b.startAt) || a.id - b.id)
    .map((s, index) => ({
      id: s.id,
      number: before + index + 1,
      title: s.title,
      startAt: s.startAt,
      endAt: s.endAt,
      status: s.status,
      teacher: nameOf(s.teacherId),
    }));

  return {
    ...summary,
    sessionsBefore: before,
    createdBy: nameOf(enrollment.createdById),
    payments: row.payments
      .map((p) => ({
        id: p.id,
        amountCents: p.amountCents,
        method: p.method,
        paidAt: p.paidAt,
        reference: p.reference || null,
        note: p.note || null,
        recordedBy: nameOf(p.recordedById),
        voidedAt: p.voidedAt || null,
        voidReason: p.voidReason || null,
        voidedBy: nameOf(p.voidedById),
        createdAt: p.createdAt,
      }))
      .reverse(),
    sessions,
    history: history.map((h) => ({ id: h.id, action: h.action, meta: h.meta || {}, at: h.createdAt, by: nameOf(h.actorId) })),
  };
}

/** For the admin overview: programs with a payment overdue or due within a week. */
export async function programPaymentAttention(db, now = new Date()) {
  const programs = await listPrograms(db, { where: { status: { in: [...TRACKED_STATUSES] } }, now });
  return {
    overdue: programs.filter((p) => p.overdue).length,
    dueSoon: programs.filter((p) => !p.overdue && p.dueSoon).length,
  };
}

// ─── Changes ────────────────────────────────────────────────────────────────

async function programPackageId(tx) {
  const existing = await tx.package.findUnique({ where: { catalogKey: PROGRAM_PACKAGE_KEY }, select: { id: true } });
  if (existing) return existing.id;
  const created = await tx.package.create({
    data: {
      title: "Program",
      description: "Sessions of a program assigned by the team",
      catalogKey: PROGRAM_PACKAGE_KEY,
      active: false,
      priceType: "CUSTOM",
      audience: "INDIVIDUAL",
    },
    select: { id: true },
  });
  return created.id;
}

async function activateWithClient(tx, enrollment, now) {
  if (enrollment.userPackageId) {
    await tx.userPackage.update({ where: { id: enrollment.userPackageId }, data: { status: "active" } });
    return tx.programEnrollment.update({
      where: { id: enrollment.id },
      data: { status: "active", activatedAt: enrollment.activatedAt || now, endedAt: null },
    });
  }
  const packageId = await programPackageId(tx);
  const credits = await tx.userPackage.create({
    data: {
      userId: enrollment.userId,
      packageId,
      title: enrollment.title,
      lessonType: enrollment.lessonType,
      minutesPerSession: enrollment.minutesPerSession,
      sessionsTotal: enrollment.sessionsTotal,
      // Sessions done before the program was tracked here are already used.
      sessionsUsed: enrollment.sessionsBefore || 0,
      status: "active",
      expiresAt: null,
    },
    select: { id: true },
  });
  return tx.programEnrollment.update({
    where: { id: enrollment.id },
    data: { status: "active", activatedAt: now, endedAt: null, userPackageId: credits.id },
  });
}

async function outstandingCents(tx, enrollmentId) {
  const [installments, payments] = await Promise.all([
    tx.programInstallment.findMany({ where: { enrollmentId } }),
    tx.programPayment.findMany({ where: { enrollmentId } }),
  ]);
  const due = installments.filter((i) => !i.waivedAt).reduce((sum, i) => sum + i.amountCents, 0);
  const paid = payments.filter((p) => !p.voidedAt).reduce((sum, p) => sum + p.amountCents, 0);
  return due - paid;
}

/**
 * Assign a program to a learner. With `firstPayment`, the payment is recorded
 * and the program starts at once; with `activate`, it starts without one.
 */
export async function assignProgram(db, input, actorId, now = new Date()) {
  const learner = await db.user.findUnique({ where: { id: input.userId }, select: { id: true, deletedAt: true, isDisabled: true } });
  if (!learner || learner.deletedAt) throw new ProgramError(404, "LEARNER_NOT_FOUND", "Learner not found");
  if (input.sessionsBefore >= input.sessionsTotal) {
    throw new ProgramError(422, "SESSIONS_BEFORE_TOO_MANY", "Sessions already done must be fewer than the program's sessions");
  }
  if (input.paymentsCount > input.sessionsTotal) {
    throw new ProgramError(422, "TOO_MANY_PAYMENTS", "A program can't have more payments than sessions");
  }
  if (input.firstPayment && input.firstPayment.amountCents > input.priceCents && !input.firstPayment.allowOverpay) {
    throw new ProgramError(422, "OVERPAYMENT", "The first payment is more than the program's price");
  }

  const plan = buildInstallmentPlan(input);
  return db.$transaction(async (tx) => {
    let enrollment = await tx.programEnrollment.create({
      data: {
        userId: input.userId,
        title: input.title,
        kind: input.kind,
        stageId: input.kind === "stage" ? input.stageId || null : null,
        format: input.format,
        lessonType: FORMAT_LESSON_TYPES[input.format],
        minutesPerSession: input.minutesPerSession,
        sessionsTotal: input.sessionsTotal,
        sessionsBefore: input.sessionsBefore,
        perWeek: input.perWeek,
        listPriceCents: input.listPriceCents,
        priceCents: input.priceCents,
        paymentsCount: plan.length,
        startDate: input.startDate,
        status: "pending",
        notes: input.notes || null,
        createdById: actorId,
      },
    });
    await tx.programInstallment.createMany({ data: plan.map((step) => ({ ...step, enrollmentId: enrollment.id })) });
    if (input.firstPayment) {
      await tx.programPayment.create({ data: paymentData(enrollment.id, input.firstPayment, actorId, now) });
    }
    if (input.firstPayment || input.activate) enrollment = await activateWithClient(tx, enrollment, now);
    return enrollment;
  });
}

function paymentData(enrollmentId, payment, actorId, now) {
  return {
    enrollmentId,
    amountCents: payment.amountCents,
    method: payment.method,
    paidAt: payment.paidAt || now,
    reference: payment.reference || null,
    note: payment.note || null,
    recordedById: actorId,
  };
}

async function findEnrollment(tx, id) {
  const enrollment = await tx.programEnrollment.findUnique({ where: { id } });
  if (!enrollment) throw new ProgramError(404, "PROGRAM_NOT_FOUND", "Program not found");
  return enrollment;
}

/** Record money received. A waiting program starts on its first payment. */
export async function recordProgramPayment(db, id, input, actorId, now = new Date()) {
  return db.$transaction(async (tx) => {
    const enrollment = await findEnrollment(tx, id);
    const owed = await outstandingCents(tx, id);
    if (input.amountCents > owed && !input.allowOverpay) {
      throw new ProgramError(422, "OVERPAYMENT", owed > 0 ? "This is more than what is still owed" : "Nothing is owed on this program");
    }
    const payment = await tx.programPayment.create({ data: paymentData(id, input, actorId, now) });
    const activated = enrollment.status === "pending" && input.activate !== false;
    if (activated) await activateWithClient(tx, enrollment, now);
    return { payment, activated };
  });
}

/** Undo a payment entered by mistake. It stays on record, struck out. */
export async function voidProgramPayment(db, id, paymentId, reason, actorId, now = new Date()) {
  return db.$transaction(async (tx) => {
    await findEnrollment(tx, id);
    const payment = await tx.programPayment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.enrollmentId !== id) throw new ProgramError(404, "PAYMENT_NOT_FOUND", "Payment not found");
    if (payment.voidedAt) throw new ProgramError(409, "ALREADY_VOIDED", "This payment was already voided");
    return tx.programPayment.update({
      where: { id: paymentId },
      data: { voidedAt: now, voidReason: reason, voidedById: actorId },
    });
  });
}

/** Activate, pause, resume, complete, reopen or cancel. */
export async function changeProgramStatus(db, id, action, now = new Date()) {
  const move = STATUS_ACTIONS[action];
  if (!move) throw new ProgramError(400, "UNKNOWN_ACTION", "Unknown action");
  return db.$transaction(async (tx) => {
    const enrollment = await findEnrollment(tx, id);
    if (!move.from.includes(enrollment.status)) {
      throw new ProgramError(409, "STATUS_CHANGE_NOT_ALLOWED", `A ${enrollment.status} program can't be changed that way`);
    }
    if (action === "activate") return activateWithClient(tx, enrollment, now);
    if (enrollment.userPackageId) {
      await tx.userPackage.update({ where: { id: enrollment.userPackageId }, data: { status: PACKAGE_STATUS_FOR[move.to] } });
    }
    return tx.programEnrollment.update({
      where: { id },
      data: {
        status: move.to,
        endedAt: move.to === "completed" || move.to === "canceled" ? now : null,
      },
    });
  });
}

/** Change one installment's amount or planned date, or waive it. */
export async function updateProgramInstallment(db, id, installmentId, changes) {
  return db.$transaction(async (tx) => {
    await findEnrollment(tx, id);
    const installment = await tx.programInstallment.findUnique({ where: { id: installmentId } });
    if (!installment || installment.enrollmentId !== id) throw new ProgramError(404, "INSTALLMENT_NOT_FOUND", "Payment not found in this program");
    const data = {};
    if (changes.amountCents !== undefined) data.amountCents = changes.amountCents;
    if (changes.dueDate !== undefined) data.dueDate = changes.dueDate;
    if (changes.waived === true) {
      data.waivedAt = installment.waivedAt || new Date();
      data.waivedReason = changes.waivedReason || installment.waivedReason || null;
    }
    if (changes.waived === false) {
      data.waivedAt = null;
      data.waivedReason = null;
    }
    const updated = await tx.programInstallment.update({ where: { id: installmentId }, data });
    if (data.amountCents !== undefined) {
      const all = await tx.programInstallment.findMany({ where: { enrollmentId: id } });
      await tx.programEnrollment.update({
        where: { id },
        data: { priceCents: all.reduce((sum, i) => sum + i.amountCents, 0) },
      });
    }
    return { before: installment, after: updated };
  });
}

/** Notes and the title. */
export async function updateProgramDetails(db, id, changes) {
  const enrollment = await findEnrollment(db, id);
  const data = {};
  if (changes.notes !== undefined) data.notes = changes.notes || null;
  if (changes.title !== undefined) data.title = changes.title;
  if (!Object.keys(data).length) return enrollment;
  const updated = await db.programEnrollment.update({ where: { id }, data });
  if (data.title && enrollment.userPackageId) {
    await db.userPackage.update({ where: { id: enrollment.userPackageId }, data: { title: data.title } });
  }
  return updated;
}
