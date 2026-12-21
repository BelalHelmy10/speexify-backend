// src/services/packageBillingService.js
//
// Course payments: the packs the team activates for a learner (4, 12, 24
// sessions…, a UserPackage with no paid online order) and the money side the
// team enters for each: the agreed price, planned payments (any amounts, any
// dates, or none) and the payments received. Packs bought online through
// Paymob are paid already and are left out. Sessions and credits are never
// changed here.
//
// What has been paid toward each planned payment is never stored: payments
// (including a paid Paymob order) are spread over the plan oldest first, every
// time, so partial payments, voids and waivers always add up.

import { remainingCreditMinutes, minutesPerCredit, usedCreditMinutes, formatCreditAmount } from "./packageCredits.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export const DUE_SOON_DAYS = 7;
export const PAYMENT_METHODS = Object.freeze(["cash", "instapay", "vodafone_cash", "bank_transfer", "card", "other"]);

export class BillingError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const time = (value) => new Date(value).getTime();

/**
 * Sessions held so far. A booking takes its credit when it's made, so the
 * credits used include sessions still to come; those aren't done yet.
 */
export function sessionsDone(pack, upcomingCount = 0) {
  const used = usedCreditMinutes(pack) / minutesPerCredit(pack);
  return formatCreditAmount(Math.max(0, used - upcomingCount));
}

/**
 * Where the package stands for the learner. Used up means every session has
 * been held, not just booked; a pack with sessions still ahead is running.
 */
export function courseState(pack, now = new Date(), upcomingCount = 0) {
  if (pack.status && pack.status !== "active") return pack.status;
  if (pack.expiresAt && time(pack.expiresAt) <= time(now)) return "expired";
  if (remainingCreditMinutes(pack) <= 0 && upcomingCount === 0) return "used_up";
  if (sessionsDone(pack, upcomingCount) === 0) return "not_started";
  return "active";
}

/** The package's catalog price in minor units, as checkout would charge it. */
export function catalogPriceCents(pkg) {
  if (!pkg || String(pkg.priceType || "").toUpperCase() === "CUSTOM") return null;
  const base = Number(pkg.priceUSD); // historical name: the base EGP amount
  return Number.isFinite(base) && base > 0 ? Math.round(base * 100) : null;
}

/**
 * Everything the admin sees about one assigned package. `upcoming` are its
 * booked sessions still to come.
 */
export function summarizeCourse({ pack, learner = null, pkg = null, order = null, billing = null, installments = [], payments = [], upcoming = [] }, now = new Date()) {
  const nowMs = time(now);
  const soonMs = nowMs + DUE_SOON_DAYS * DAY_MS;
  const paidOnline = order && order.status === "paid" ? order.amountCents : 0;
  const live = payments.filter((p) => !p.voidedAt);
  const paidCents = paidOnline + live.reduce((sum, p) => sum + p.amountCents, 0);
  const priceCents = billing?.priceCents ?? (paidOnline ? order.amountCents : null);

  // Payments fill the planned payments in date order, undated ones last.
  let unallocated = paidCents;
  const plan = [...installments]
    .sort((a, b) => (a.dueDate ? time(a.dueDate) : Infinity) - (b.dueDate ? time(b.dueDate) : Infinity) || a.id - b.id)
    .map((inst) => {
      const waived = Boolean(inst.waivedAt);
      const paid = waived ? 0 : Math.min(inst.amountCents, unallocated);
      if (!waived) unallocated -= paid;
      const remaining = waived ? 0 : inst.amountCents - paid;
      const due = inst.dueDate ? time(inst.dueDate) : null;
      // A payment due on a day is late once that day is over.
      const overdue = remaining > 0 && due !== null && due + DAY_MS <= nowMs;
      const dueSoon = remaining > 0 && due !== null && !overdue && due <= soonMs;
      return {
        id: inst.id,
        dueDate: inst.dueDate || null,
        amountCents: inst.amountCents,
        paidCents: paid,
        remainingCents: remaining,
        note: inst.note || null,
        state: waived ? "waived" : remaining === 0 ? "paid" : paid > 0 ? "partial" : "unpaid",
        overdue,
        dueSoon,
        waivedAt: inst.waivedAt || null,
        waivedReason: inst.waivedReason || null,
      };
    });

  const plannedCents = plan.reduce((sum, r) => sum + (r.state === "waived" ? 0 : r.amountCents), 0);
  const waivedCents = plan.reduce((sum, r) => sum + (r.state === "waived" ? r.amountCents : 0), 0);
  const owedCents = priceCents === null ? null : Math.max(0, priceCents - waivedCents);
  const outstandingCents = owedCents === null ? null : Math.max(0, owedCents - paidCents);
  const overdueCents = plan.reduce((sum, r) => sum + (r.overdue ? r.remainingCents : 0), 0);
  const dueSoonCents = plan.reduce((sum, r) => sum + (r.dueSoon ? r.remainingCents : 0), 0);
  const next = plan.find((r) => r.remainingCents > 0) || null;
  const used = formatCreditAmount(usedCreditMinutes(pack) / minutesPerCredit(pack));
  const left = formatCreditAmount(remainingCreditMinutes(pack) / minutesPerCredit(pack));
  const upcomingSorted = upcoming.slice().sort((a, b) => time(a.startAt) - time(b.startAt));

  let payState;
  if (owedCents === null) payState = paidCents > 0 ? "partial" : "unset";
  else payState = paidCents >= owedCents ? "paid" : paidCents > 0 ? "partial" : "unpaid";

  return {
    id: pack.id,
    title: pack.title,
    packageId: pack.packageId,
    packageTitle: pkg?.title || null,
    lessonType: pack.lessonType || null,
    minutesPerSession: pack.minutesPerSession || null,
    assignedAt: pack.createdAt,
    expiresAt: pack.expiresAt || null,
    state: courseState(pack, now, upcomingSorted.length),
    learner: learner
      ? { id: learner.id, name: learner.name || null, email: learner.email || null, phone: learner.phone || null, language: learner.language || null }
      : { id: pack.userId, name: null, email: null, phone: null, language: null },
    sessions: {
      total: pack.sessionsTotal,
      used,
      // Held so far, and not yet booked.
      done: sessionsDone(pack, upcomingSorted.length),
      left,
      upcoming: upcomingSorted.length,
      nextAt: upcomingSorted[0]?.startAt || null,
    },
    online: order ? { id: order.id, status: order.status, amountCents: order.amountCents, paidAt: order.status === "paid" ? order.updatedAt : null } : null,
    priceSet: billing?.priceCents !== null && billing?.priceCents !== undefined,
    catalogPriceCents: catalogPriceCents(pkg),
    currency: billing?.currency || order?.currency || "EGP",
    notes: billing?.notes || "",
    // Off the list (the team's choice); the pack itself is untouched.
    hidden: Boolean(billing?.hiddenAt),
    position: billing?.position ?? null,
    money: {
      priceCents,
      owedCents,
      paidCents,
      paidOnlineCents: paidOnline,
      outstandingCents,
      overpaidCents: owedCents === null ? 0 : Math.max(0, paidCents - owedCents),
      overdueCents,
      dueSoonCents,
      waivedCents,
      // Owed but not in the plan, after payments beyond the plan.
      unscheduledCents: owedCents === null || !plan.length ? 0 : Math.max(0, owedCents - plannedCents - Math.max(0, paidCents - plannedCents)),
    },
    payState,
    paidOnline: paidOnline > 0,
    overdue: overdueCents > 0,
    dueSoon: dueSoonCents > 0,
    nextDue: next && { id: next.id, dueDate: next.dueDate, remainingCents: next.remainingCents, overdue: next.overdue, dueSoon: next.dueSoon },
    lastPaymentAt: live.length ? live.reduce((last, p) => (time(p.paidAt) > time(last) ? p.paidAt : last), live[0].paidAt) : order?.status === "paid" ? order.updatedAt : null,
    plan,
  };
}

/** Totals and counts for the cards and filter chips. Hidden packs only count as hidden. */
export function summarizeBook(all) {
  const courses = all.filter((c) => !c.hidden);
  const counts = { all: courses.length, hidden: all.length - courses.length, active: 0, not_started: 0, used_up: 0, expired: 0, other: 0, unset: 0, unpaid: 0, partial: 0, paid: 0, overdue: 0, dueSoon: 0 };
  const money = { agreedCents: 0, collectedCents: 0, outstandingCents: 0, overdueCents: 0, dueSoonCents: 0 };
  for (const c of courses) {
    const stateKey = ["active", "not_started", "used_up", "expired"].includes(c.state) ? c.state : "other";
    counts[stateKey] += 1;
    counts[c.payState] += 1;
    if (c.overdue) counts.overdue += 1;
    if (c.dueSoon) counts.dueSoon += 1;
    money.collectedCents += c.money.paidCents;
    money.agreedCents += c.money.owedCents || 0;
    money.outstandingCents += c.money.outstandingCents || 0;
    money.overdueCents += c.money.overdueCents;
    money.dueSoonCents += c.money.dueSoonCents;
  }
  return { counts, money };
}

// ─── Loading ────────────────────────────────────────────────────────────────

const packSelect = {
  id: true, userId: true, packageId: true, orderId: true, title: true, lessonType: true, minutesPerSession: true,
  sessionsTotal: true, sessionsUsed: true, partialMinutesUsed: true, expiresAt: true, status: true, createdAt: true,
};

function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row[key])) map.set(row[key], []);
    map.get(row[key]).push(row);
  }
  return map;
}

/** Fetch what each package's summary needs, in a few batched queries. */
export async function hydrateCourses(db, packs, now = new Date()) {
  if (!packs.length) return [];
  const ids = packs.map((p) => p.id);
  const userIds = [...new Set(packs.map((p) => p.userId))];
  const packageIds = [...new Set(packs.map((p) => p.packageId))];
  const orderIds = packs.map((p) => p.orderId).filter(Boolean);
  const [learners, pkgs, orders, billings, debits] = await Promise.all([
    db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true, phone: true, language: true } }),
    db.package.findMany({ where: { id: { in: packageIds } }, select: { id: true, title: true, priceUSD: true, priceType: true } }),
    orderIds.length
      ? db.order.findMany({ where: { id: { in: orderIds } }, select: { id: true, amountCents: true, currency: true, status: true, updatedAt: true } })
      : [],
    db.packageBilling.findMany({ where: { userPackageId: { in: ids } } }),
    db.creditDebit.findMany({ where: { userPackageId: { in: ids }, reversedAt: null }, select: { sessionId: true, userPackageId: true } }),
  ]);
  const billingIds = billings.map((b) => b.id);
  const sessionIds = [...new Set(debits.map((d) => d.sessionId))];
  const [installments, payments, upcoming] = await Promise.all([
    billingIds.length ? db.packageInstallment.findMany({ where: { billingId: { in: billingIds } } }) : [],
    billingIds.length ? db.packagePayment.findMany({ where: { billingId: { in: billingIds } }, orderBy: [{ paidAt: "asc" }, { id: "asc" }] }) : [],
    sessionIds.length
      ? db.session.findMany({ where: { id: { in: sessionIds }, status: "scheduled", startAt: { gt: now } }, select: { id: true, startAt: true } })
      : [],
  ]);

  const learnerBy = new Map(learners.map((u) => [u.id, u]));
  const pkgBy = new Map(pkgs.map((p) => [p.id, p]));
  const orderBy = new Map(orders.map((o) => [o.id, o]));
  const billingBy = new Map(billings.map((b) => [b.userPackageId, b]));
  const installmentsBy = groupBy(installments, "billingId");
  const paymentsBy = groupBy(payments, "billingId");
  const upcomingIds = new Map(upcoming.map((s) => [s.id, s]));
  const upcomingBy = new Map();
  for (const debit of debits) {
    const session = upcomingIds.get(debit.sessionId);
    if (!session) continue;
    if (!upcomingBy.has(debit.userPackageId)) upcomingBy.set(debit.userPackageId, []);
    upcomingBy.get(debit.userPackageId).push(session);
  }

  return packs.map((pack) => {
    const billing = billingBy.get(pack.id) || null;
    return {
      pack,
      learner: learnerBy.get(pack.userId) || null,
      pkg: pkgBy.get(pack.packageId) || null,
      order: pack.orderId ? orderBy.get(pack.orderId) || null : null,
      billing,
      installments: billing ? installmentsBy.get(billing.id) || [] : [],
      payments: billing ? paymentsBy.get(billing.id) || [] : [],
      upcoming: upcomingBy.get(pack.id) || [],
    };
  });
}

/** A pack bought online is paid through checkout, not tracked here. */
export const boughtOnline = (row) => Boolean(row.order && row.order.status === "paid");

/** The packs the team activated (online purchases left out), summarized. */
export async function listCourses(db, { where = {}, now = new Date(), take = 3000 } = {}) {
  const packs = await db.userPackage.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take, select: packSelect });
  const rows = await hydrateCourses(db, packs, now);
  return rows.filter((row) => !boughtOnline(row)).map((row) => summarizeCourse(row, now));
}

/** One package with its payments, sessions and history, for the detail panel. */
export async function getCourseDetail(db, id, now = new Date()) {
  const pack = await db.userPackage.findUnique({ where: { id }, select: packSelect });
  if (!pack) return null;
  const [row] = await hydrateCourses(db, [pack], now);
  const summary = summarizeCourse(row, now);

  const debits = await db.creditDebit.findMany({ where: { userPackageId: id, reversedAt: null }, select: { sessionId: true } });
  const sessionRows = debits.length
    ? await db.session.findMany({
        where: { id: { in: [...new Set(debits.map((d) => d.sessionId))] } },
        select: { id: true, title: true, startAt: true, status: true, teacherId: true },
      })
    : [];
  const history = await db.audit.findMany({ where: { entity: "UserPackage", entityId: id }, orderBy: { createdAt: "desc" }, take: 50 });
  const peopleIds = [
    ...sessionRows.map((s) => s.teacherId),
    ...row.payments.flatMap((p) => [p.recordedById, p.voidedById]),
    ...history.map((h) => h.actorId),
  ].filter(Boolean);
  const people = peopleIds.length
    ? await db.user.findMany({ where: { id: { in: [...new Set(peopleIds)] } }, select: { id: true, name: true, email: true } })
    : [];
  const nameOf = (userId) => {
    const person = people.find((p) => p.id === userId);
    return person ? person.name || person.email : null;
  };

  return {
    ...summary,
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
      }))
      .reverse(),
    sessionsList: sessionRows
      .sort((a, b) => time(b.startAt) - time(a.startAt))
      .map((s) => ({ id: s.id, title: s.title, startAt: s.startAt, status: s.status, teacher: nameOf(s.teacherId) })),
    history: history.map((h) => ({ id: h.id, action: h.action, meta: h.meta || {}, at: h.createdAt, by: nameOf(h.actorId) })),
  };
}

/** For the admin overview: packages with a planned payment overdue or due within a week. */
export async function coursePaymentAttention(db, now = new Date()) {
  const billings = await db.packageBilling.findMany({ select: { userPackageId: true } });
  if (!billings.length) return { overdue: 0, dueSoon: 0 };
  const courses = await listCourses(db, { where: { id: { in: billings.map((b) => b.userPackageId) } }, now });
  const listed = courses.filter((c) => !c.hidden);
  return {
    overdue: listed.filter((c) => c.overdue).length,
    dueSoon: listed.filter((c) => !c.overdue && c.dueSoon).length,
  };
}

// ─── Changes ────────────────────────────────────────────────────────────────

async function findPack(tx, id) {
  const pack = await tx.userPackage.findUnique({ where: { id }, select: { id: true, orderId: true } });
  if (!pack) throw new BillingError(404, "PACKAGE_NOT_FOUND", "This package was not found");
  return pack;
}

async function ensureBilling(tx, userPackageId) {
  const existing = await tx.packageBilling.findUnique({ where: { userPackageId } });
  return existing || tx.packageBilling.create({ data: { userPackageId } });
}

/** Set the agreed price (null clears it), the notes, and/or take it off the list. */
export async function updateBilling(db, id, changes, now = new Date()) {
  return db.$transaction(async (tx) => {
    await findPack(tx, id);
    const billing = await ensureBilling(tx, id);
    const data = {};
    if (changes.priceCents !== undefined) data.priceCents = changes.priceCents;
    if (changes.notes !== undefined) data.notes = changes.notes || null;
    if (changes.hidden !== undefined) data.hiddenAt = changes.hidden ? billing.hiddenAt || now : null;
    const updated = Object.keys(data).length ? await tx.packageBilling.update({ where: { id: billing.id }, data }) : billing;
    return { before: billing, after: updated };
  });
}

/**
 * Save the order the team dragged the list into: the packs shown, top to
 * bottom. Packs not given keep their place.
 */
export async function saveListOrder(db, ids) {
  return db.$transaction(async (tx) => {
    const packs = await tx.userPackage.findMany({ where: { id: { in: ids } }, select: { id: true } });
    const known = new Set(packs.map((p) => p.id));
    let position = 0;
    for (const id of ids) {
      if (!known.has(id)) continue;
      position += 1;
      const billing = await ensureBilling(tx, id);
      if (billing.position !== position) await tx.packageBilling.update({ where: { id: billing.id }, data: { position } });
    }
    return { count: position };
  });
}

/** Replace the planned payments with the given list (amounts and optional dates). */
export async function saveSchedule(db, id, items, now = new Date()) {
  return db.$transaction(async (tx) => {
    await findPack(tx, id);
    const billing = await ensureBilling(tx, id);
    const previous = await tx.packageInstallment.findMany({ where: { billingId: billing.id } });
    const wasWaived = new Map(previous.filter((p) => p.waivedAt).map((p) => [p.id, p.waivedAt]));
    await tx.packageInstallment.deleteMany({ where: { billingId: billing.id } });
    if (items.length) {
      await tx.packageInstallment.createMany({
        data: items.map((item) => ({
          billingId: billing.id,
          dueDate: item.dueDate || null,
          amountCents: item.amountCents,
          note: item.note || null,
          waivedAt: item.waived ? wasWaived.get(item.id) || now : null,
          waivedReason: item.waived ? item.waivedReason || null : null,
        })),
      });
    }
    return { count: items.length, totalCents: items.reduce((sum, i) => sum + i.amountCents, 0) };
  });
}

async function outstanding(tx, billing, orderId) {
  if (billing.priceCents === null || billing.priceCents === undefined) return null;
  const [installments, payments, order] = await Promise.all([
    tx.packageInstallment.findMany({ where: { billingId: billing.id } }),
    tx.packagePayment.findMany({ where: { billingId: billing.id } }),
    orderId ? tx.order.findUnique({ where: { id: orderId }, select: { status: true, amountCents: true } }) : null,
  ]);
  const waived = installments.filter((i) => i.waivedAt).reduce((sum, i) => sum + i.amountCents, 0);
  const paid =
    payments.filter((p) => !p.voidedAt).reduce((sum, p) => sum + p.amountCents, 0) +
    (order?.status === "paid" ? order.amountCents : 0);
  return billing.priceCents - waived - paid;
}

/** Record money received. More than what's owed needs `allowOverpay`. */
export async function recordPayment(db, id, input, actorId, now = new Date()) {
  return db.$transaction(async (tx) => {
    const pack = await findPack(tx, id);
    const billing = await ensureBilling(tx, id);
    const owed = await outstanding(tx, billing, pack.orderId);
    if (owed !== null && input.amountCents > owed && !input.allowOverpay) {
      throw new BillingError(422, "OVERPAYMENT", owed > 0 ? "This is more than what is still owed" : "Nothing is owed on this package");
    }
    return tx.packagePayment.create({
      data: {
        billingId: billing.id,
        amountCents: input.amountCents,
        method: input.method,
        paidAt: input.paidAt || now,
        reference: input.reference || null,
        note: input.note || null,
        recordedById: actorId,
      },
    });
  });
}

/** Undo a payment entered by mistake. It stays on record, struck out. */
export async function voidPayment(db, id, paymentId, reason, actorId, now = new Date()) {
  return db.$transaction(async (tx) => {
    await findPack(tx, id);
    const billing = await tx.packageBilling.findUnique({ where: { userPackageId: id } });
    const payment = await tx.packagePayment.findUnique({ where: { id: paymentId } });
    if (!billing || !payment || payment.billingId !== billing.id) throw new BillingError(404, "PAYMENT_NOT_FOUND", "Payment not found");
    if (payment.voidedAt) throw new BillingError(409, "ALREADY_VOIDED", "This payment was already voided");
    return tx.packagePayment.update({ where: { id: paymentId }, data: { voidedAt: now, voidReason: reason, voidedById: actorId } });
  });
}
